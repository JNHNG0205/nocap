// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {EvaluatorRegistry} from "../src/EvaluatorRegistry.sol";

contract EvaluatorRegistryTest is Test {
    address gov = makeAddr("gov");
    address e1 = makeAddr("e1");
    address e2 = makeAddr("e2");
    address e3 = makeAddr("e3");
    EvaluatorRegistry reg;

    function setUp() public {
        address[] memory initial = new address[](2);
        initial[0] = e1;
        initial[1] = e2;
        reg = new EvaluatorRegistry(gov, initial);
    }

    function test_constructorApprovesInitialList() public view {
        assertEq(reg.count(), 2);
        assertEq(reg.evaluatorAt(0), e1);
        assertEq(reg.evaluatorAt(1), e2);
        assertTrue(reg.isApproved(e1));
        assertFalse(reg.isApproved(e3));
    }

    function test_governanceCanAdd() public {
        vm.expectEmit(address(reg));
        emit EvaluatorRegistry.EvaluatorAdded(e3);
        vm.prank(gov);
        reg.add(e3);
        assertTrue(reg.isApproved(e3));
        assertEq(reg.count(), 3);
    }

    function test_governanceCanRemove() public {
        vm.expectEmit(address(reg));
        emit EvaluatorRegistry.EvaluatorRemoved(e1);
        vm.prank(gov);
        reg.remove(e1);
        assertFalse(reg.isApproved(e1));
        assertEq(reg.count(), 1);
        assertEq(reg.evaluatorAt(0), e2);
    }

    function test_nonGovernanceCannotAdd() public {
        vm.expectRevert(EvaluatorRegistry.NotGovernance.selector);
        reg.add(e3);
    }

    function test_nonGovernanceCannotRemove() public {
        vm.expectRevert(EvaluatorRegistry.NotGovernance.selector);
        reg.remove(e1);
    }

    function test_cannotAddTwice() public {
        vm.prank(gov);
        vm.expectRevert(EvaluatorRegistry.AlreadyApproved.selector);
        reg.add(e1);
    }

    function test_cannotRemoveUnknown() public {
        vm.prank(gov);
        vm.expectRevert(EvaluatorRegistry.NotApproved.selector);
        reg.remove(e3);
    }
}
